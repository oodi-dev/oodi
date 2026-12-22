import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { poll, settled } from './browser-test-utils';
import type { EpicView, ServerMessage } from './src/generated/protocol';

const trash = process.env.OODI_TEST_EPIC_TRASH;
if (process.platform === 'darwin') {
  assert(trash || process.env.OODI_TEST_NATIVE_EPIC_TRASH === '1', 'Run Epics through browser-test-stack.ts');
  console.log(trash ? 'Simulated macOS Trash' : 'Native macOS Trash');
}

/** Also guard the opt-in native run before pressing Delete. */
export function deletionFixture(epic: EpicView) {
  const { dir, id } = epic;
  assert(dir && lstatSync(dir).isDirectory());
  const stack = path.dirname(realpathSync(process.env.OODI_TEST_CONFIG_HOME!));
  assert.equal(realpathSync(dir), path.join(stack, 'state/oodi/epics', String(id)));
  return dir;
}

export function expectMoved(dir: string) {
  assert(!existsSync(dir), 'the original folder remains');
  if (!trash) return;
  const destinations = readdirSync(trash)
    .filter((name) => name.startsWith('moved-'))
    .map((name) => path.join(trash, name, path.basename(dir)))
    .filter((folder) => existsSync(path.join(folder, 'index.md')) && existsSync(path.join(folder, '.git')));
  assert.equal(destinations.length, 1);
}

/** Hold a second client's Delete while the browser and REST keep working. */
export async function checkTrashRefusal(page: Page, id: number, dir: string, ids: number[], repo: string) {
  if (!trash) {
    console.log('SKIP held Delete and refusal retry (requires simulated macOS Trash)');
    return;
  }
  const backend = process.env.OODI_TEST_BACKEND_URL!;
  assert.match(backend, /^http:\/\/127\.0\.0\.1:\d+$/);
  const headers = { Authorization: `Bearer ${process.env.OODI_AUTH_TOKEN}` };
  const hold = path.join(trash, `hold-${id}`);
  const index = () => readFileSync(path.join(dir, 'index.md'), 'utf8');
  const before = index();
  const intact = async () => {
    const response = await fetch(`${backend}/api/epics/${id}`, { headers, signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    const epic = await response.json();
    assert.equal(epic.id, id);
    assert.equal(epic.dir, dir);
    assert.deepEqual(epic.tasks.map((task: { id: number }) => task.id).sort(), [...ids].sort());
    assert.equal(index(), before);
  };
  const socket = new WebSocket(`${backend.replace('http', 'ws')}/ws/control`, { headers } as unknown as string[]);
  const results: Extract<ServerMessage, { type: 'command_result' }>[] = [];
  let heartbeat = false;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data) as ServerMessage;
    if (message.type !== 'command_result') return;
    if (message.request_id == null) heartbeat = true;
    else results.push(message);
  };
  try {
    await poll(() => socket.readyState === WebSocket.OPEN, { timeout: 3000 });
    writeFileSync(hold, '', { flag: 'wx' });
    try {
      socket.send(JSON.stringify({ request_id: '1', type: 'epic_action', id, action: { type: 'delete' } }));
      socket.send(JSON.stringify({ request_id: '2', type: 'ping' }));
      socket.send(JSON.stringify({ request_id: '3', type: 'ping' }));
      await poll(() => existsSync(`${hold}.entered`), { timeout: 3000, message: 'Delete never reached Trash' });
      await Promise.all([
        settled(page, 3000),
        intact(),
        poll(() => heartbeat, { timeout: 3000 }),
        fetch(`${backend}/api/sessions`, { headers, signal: AbortSignal.timeout(3000) }).then((r) =>
          assert.equal(r.status, 200),
        ),
        fetch(`${backend}/api/tasks`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Late join',
            body: '',
            repo,
            implementer: { cli: 'claude' },
            draft: true,
            epic: id,
          }),
          signal: AbortSignal.timeout(3000),
        }).then(async (r) => {
          assert.equal(r.status, 400);
          assert.match(await r.text(), /being deleted/);
        }),
      ]);
      assert.deepEqual(results, [], 'no numbered reply before release');
    } finally {
      if (existsSync(`${hold}.entered`)) unlinkSync(hold);
    }
    await poll(() => results.length >= 3, { timeout: 3000 });
    assert.deepEqual(
      results.map((r) => r.request_id),
      ['1', '2', '3'],
    );
    assert.match(results[0].error!, /Simulated Trash refusal/);
    assert.deepEqual(
      results.slice(1).map((r) => r.error),
      [null, null],
    );
    await intact();
    console.log('PASS held Delete, concurrent join refusal, numbered replies and preserved epic');
  } finally {
    socket.close();
  }
}
